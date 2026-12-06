// The vault against an in-memory disk (the Electron bridge faked): trash, moving files, rebuilding the cache.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as Y from 'yjs'

type Hook = (path: string) => void
const disk = new Map<string, string>()
const state = new Map<string, Uint8Array>()
let onRead: Hook | null = null
let closing: (() => void) | null = null
let closed = 0
const fake = {
  readState: async (id: string) => state.get(id) ?? null,
  writeState: async (id: string, bytes: Uint8Array) => void state.set(id, bytes),
  deleteState: async (id: string) => void state.delete(id),
  read: async (path: string) => {
    const text = disk.get(path) ?? null
    onRead?.(path) // something happening while the vault reads a file
    return text
  },
  write: async (path: string, text: string) => void disk.set(path, text),
  list: async () => [...disk.keys()],
  rename: async (from: string, to: string) => {
    if (disk.has(from)) (disk.set(to, disk.get(from)!), disk.delete(from))
  },
  trash: async (path: string) => void disk.delete(path),
  fileInfo: async () => null,
  readBytes: async () => null,
  writeBytes: async () => {},
  uploadBlob: async () => 'ok',
  downloadBlob: async () => 'missing',
  createOnce: async (id: string) => ({ id, created: true }),
  onChanged: () => () => {},
  onClosing: (cb: () => void) => ((closing = cb), () => {}),
  closeNow: () => void closed++,
}
const g = globalThis as Record<string, unknown>
g.window = { bedrock: fake }
g.addEventListener = () => {}

const { Vault } = await import('../src/renderer/src/vault.ts')
const vault = new Vault({ vaultPath: 'X:/v', serverUrl: 'http://127.0.0.1:9', vaultId: 'test', userName: 'Алиса' })
await vault.start()
after(() => vault.stop())
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const pathOf = (id: string) => vault.entry(id)?.path

test('deleted files go to the shared trash and come back', async () => {
  const id = vault.newNote('', 'note')
  vault.replaceText(id, 'текст')
  const path = pathOf(id)!
  vault.remove(id)
  assert.equal(vault.entry(id), undefined)
  const [t] = vault.trashed()
  assert.deepEqual([t.id, t.path, t.by], [id, path, 'Алиса'])
  vault.restoreFromTrash(id)
  assert.equal(pathOf(id), path)
  assert.equal(vault.trashed().length, 0)
})

test('moving a file into a folder keeps its id', () => {
  const id = vault.newNote('', 'note')
  assert.equal(vault.moveFile(id, 'Архив/'), null)
  assert.match(pathOf(id)!, /^Архив\/Untitled/)
})

test('rebuilding the cache does not undo a colleague edit that arrives meanwhile', async () => {
  const id = vault.newNote('', 'note')
  vault.replaceText(id, 'v1')
  await vault.rebuild() // writes v1 to disk
  await wait()
  const path = pathOf(id)!
  assert.equal(disk.get(path), 'v1')
  // While the rebuild reads this file, a colleague's edit arrives (the disk still has v1).
  const doc = vault.doc(id)!
  onRead = (p) => {
    if (p !== path) return
    onRead = null
    const remote = new Y.Doc()
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
    remote.getText('text').insert(2, ' от Боба')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), 'remote')
  }
  await vault.rebuild()
  assert.equal(vault.text(id), 'v1 от Боба')
})

test('a file changed on disk outside the app wins in a rebuild', async () => {
  const id = vault.newNote('', 'note')
  vault.replaceText(id, 'старое')
  await vault.rebuild()
  disk.set(pathOf(id)!, 'исправлено в другой программе')
  await vault.rebuild()
  assert.equal(vault.text(id), 'исправлено в другой программе')
})

test('onClosing flushes and stops the sync client before closing the window', async () => {
  const id = vault.newNote('', 'note')
  vault.replaceText(id, 'unsaved edit')
  const order: string[] = []
  const origFlush = vault.client.flush.bind(vault.client)
  const origStop = vault.client.stop.bind(vault.client)
  vault.client.flush = () => (order.push('flush'), origFlush())
  vault.client.stop = () => (order.push('stop'), origStop())
  const beforeClose = closed
  try {
    await closing!()
  } finally {
    vault.client.flush = origFlush
    vault.client.stop = origStop
  }
  assert.equal(disk.get(pathOf(id)!), 'unsaved edit')
  assert.deepEqual(order, ['flush', 'stop', 'flush'])
  assert.equal(closed, beforeClose + 1)
})
