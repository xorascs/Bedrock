// Starts `wrangler dev` and drives the vault with real clients: live edits, presence, and persistence across a restart.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import * as Y from 'yjs'
import { SyncClient } from '../../shared/sync-client.ts'

const PORT = 8799
const serverDir = fileURLToPath(new URL('..', import.meta.url))
const wrangler = fileURLToPath(new URL('../../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const persist = mkdtempSync(join(tmpdir(), 'bedrock-test-'))

async function startServer(): Promise<ChildProcess> {
  const proc = spawn(process.execPath, [wrangler, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist], {
    cwd: serverDir,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    stdio: 'ignore',
  })
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/`)).status === 404) return proc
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
function connect(user: string) {
  const meta = new Y.Doc()
  const client = new SyncClient(`ws://127.0.0.1:${PORT}/v/smoke?user=${user}`, meta)
  clients.push(client) // stopped in `finally`, so a failed assertion doesn't leave the test process hanging
  client.connect()
  return { client, files: meta.getMap<{ path: string }>('files') }
}

const names = (client: SyncClient) => [...client.awareness.getStates().values()].map((s) => s.user?.name)

test('two people edit one note live, and it survives a server restart', { timeout: 180_000 }, async () => {
  let server = await startServer()
  try {
    const alice = connect('alice')
    const bob = connect('bob')
    await until('both online', () => alice.client.status === 'online' && bob.client.status === 'online')
    assert.equal(alice.client.user, 'alice')

    const aliceNote = new Y.Doc()
    alice.client.addDoc('note-1', aliceNote)
    alice.files.set('note-1', { path: 'Hello.md' })
    aliceNote.getText('text').insert(0, 'hello')

    await until('bob sees the file', () => bob.files.has('note-1'))
    const bobNote = new Y.Doc()
    bob.client.addDoc('note-1', bobNote)
    await until('bob gets the text', () => bobNote.getText('text').toString() === 'hello')

    bobNote.getText('text').insert(5, ' world')
    await until('alice gets bob’s edit', () => aliceNote.getText('text').toString() === 'hello world')

    // Version history: each person's edits in a row are one change, with the text before and after.
    const history = async () =>
      ((await (await fetch(`http://127.0.0.1:${PORT}/v/smoke/history/note-1?user=carol`)).json()) as { author: string; before: string; after: string }[]).map((c) => [c.author, c.before, c.after])
    const expected = [['bob', 'hello', 'hello world'], ['alice', '', 'hello']]
    assert.deepEqual(await history(), expected)

    alice.client.awareness.setLocalStateField('user', { name: 'alice' })
    await until('bob sees alice online', () => names(bob.client).includes('alice'))
    const carolEarly = connect('carol')
    await until('a newcomer sees alice', () => names(carolEarly.client).includes('alice'))
    carolEarly.client.stop()

    // A dropped connection on either side must not hide anyone after reconnecting.
    const drop = (c: SyncClient) => (c as unknown as { ws: WebSocket }).ws.close()
    drop(bob.client)
    await until('bob reconnects and sees alice again', () => bob.client.status === 'online' && names(bob.client).includes('alice'))
    drop(alice.client)
    await until('bob sees alice leave', () => !names(bob.client).includes('alice'))
    await until('bob sees alice come back', () => names(bob.client).includes('alice'))

    alice.client.stop()
    await until('alice disappears for bob', () => !names(bob.client).includes('alice'))
    bob.client.stop()
    await sleep(1000) // let the server handle the last close (it flushes to storage then)

    await stopServer(server)
    server = await startServer()

    const carol = connect('carol')
    await until('carol sees the file', () => carol.files.get('note-1')?.path === 'Hello.md')
    const carolNote = new Y.Doc()
    carol.client.addDoc('note-1', carolNote)
    await until('carol gets the saved text', () => carolNote.getText('text').toString() === 'hello world')
    assert.deepEqual(await history(), expected) // kept across the restart

    // Two people open "today" at the same moment: the server lets one note through, and both get its id.
    const create = async (id: string) =>
      (await (await fetch(`http://127.0.0.1:${PORT}/v/smoke/create?user=carol`, { method: 'POST', body: JSON.stringify({ id, path: 'Daily/2026-12-05.md' }) })).json()) as { id: string; created: boolean }
    const [first, second] = await Promise.all([create('daily-a'), create('daily-b')])
    assert.equal(first.id, second.id)
    assert.deepEqual([first.created, second.created].sort(), [false, true])
    await until('carol gets the new file', () => carol.files.get(first.id)?.path === 'Daily/2026-12-05.md')
    assert.equal([...carol.files.values()].filter((f) => f.path === 'Daily/2026-12-05.md').length, 1)
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/v/smoke/create?user=carol`, { method: 'POST', body: '{"id":"../x","path":"a.md"}' })).status, 400)
    carol.client.stop()

    // Attachments: a 2.5 MB file spans three 1 MB rows and comes back byte for byte.
    const bytes = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => (i * 31) % 251)
    const hash = createHash('sha256').update(bytes).digest('hex')
    const url = `http://127.0.0.1:${PORT}/v/smoke/blob/${hash}?user=carol`
    assert.equal((await fetch(url, { method: 'HEAD' })).status, 404)
    assert.equal((await fetch(url, { method: 'PUT', body: bytes })).status, 201)
    assert.equal((await fetch(url, { method: 'PUT', body: bytes })).status, 200) // already there
    assert.equal((await fetch(url, { method: 'HEAD' })).status, 200)
    const back = new Uint8Array(await (await fetch(url)).arrayBuffer())
    assert.equal(createHash('sha256').update(back).digest('hex'), hash)
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/v/smoke/blob/${'0'.repeat(64)}?user=carol`)).status, 404)
  } finally {
    for (const c of clients) c.stop()
    await stopServer(server)
  }
})
