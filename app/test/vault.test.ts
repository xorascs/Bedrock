// The vault against an in-memory disk (the Electron bridge faked): trash, moving files, rebuilding the cache.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as Y from 'yjs'

type Hook = (path: string) => void
const disk = new Map<string, string>()
const state = new Map<string, Uint8Array>()
let onRead: Hook | null = null
let onWrite: Hook | null = null
let onWriteState: ((id: string, bytes: Uint8Array) => void) | null = null
const diskWatchers = new Set<Hook>()
const emitDiskChange = (path: string) => diskWatchers.forEach((cb) => cb(path))
let closing: (() => Promise<void> | void) | null = null
let resuming: (() => void) | null = null
let closed = 0
let auto = true // the phone's "download attachments by itself" answer
const downloaded: string[] = []
const fake = {
  readState: async (id: string) => state.get(id) ?? null,
  writeState: async (id: string, bytes: Uint8Array) => {
    onWriteState?.(id, bytes)
    state.set(id, bytes)
  },
  deleteState: async (id: string) => void state.delete(id),
  read: async (path: string) => {
    const text = disk.get(path) ?? null
    onRead?.(path) // something happening while the vault reads a file
    return text
  },
  write: async (path: string, text: string) => {
    onWrite?.(path)
    disk.set(path, text)
  },
  list: async () => [...disk.keys()],
  rename: async (from: string, to: string) => {
    if (disk.has(from)) (disk.set(to, disk.get(from)!), disk.delete(from))
  },
  trash: async (path: string) => void disk.delete(path),
  fileInfo: async () => null,
  readBytes: async () => null,
  writeBytes: async () => {},
  uploadBlob: async () => 'ok',
  downloadBlob: async (path: string) => (downloaded.push(path), 'ok'),
  createOnce: async (id: string) => ({ id, created: true }),
  onChanged: (cb: Hook) => (diskWatchers.add(cb), () => void diskWatchers.delete(cb)),
  onClosing: (cb: () => Promise<void> | void) => ((closing = cb), () => {}),
  onResume: (cb: () => void) => ((resuming = cb), () => {}),
  socketUrl: async (url: string) => url,
  autoDownload: async () => auto,
  fileUrl: (path: string) => `bedrock-file://vault/${path}`,
  closeNow: () => void closed++,
}
const g = globalThis as Record<string, unknown>
g.window = { bedrock: fake }
g.addEventListener = () => {}

const { Vault, fileUrl, decodeDocState, encodeDocState, matchExternalRenames } = await import('../src/renderer/src/vault.ts')
const vault = new Vault({ vaultPath: 'X:/v', serverUrl: 'http://127.0.0.1:9', vaultId: 'test', userName: 'Алиса' })
await vault.start()
const vaultClosing = closing!
const vaultResuming = resuming!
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

test('off Wi-Fi a phone downloads only the attachments it shows', async () => {
  auto = false
  ;(vault.client as { status: string }).status = 'online' // pump() moves files only when online
  try {
    const hash = 'a'.repeat(64)
    for (const name of ['shown.png', 'other.png']) vault.files.set(crypto.randomUUID(), { path: `img/${name}`, hash })
    await wait()
    assert.deepEqual(downloaded, [])
    assert.equal(fileUrl('img/shown.png'), 'bedrock-file://vault/img/shown.png?pending') // shown: fetched now
    await wait()
    assert.deepEqual(downloaded, ['img/shown.png'])
    assert.equal(fileUrl('img/shown.png'), 'bedrock-file://vault/img/shown.png') // a new URL: views load the file
    auto = true // back on Wi-Fi: the rest follows
    fileUrl('img/shown.png')
    await (vault as unknown as { pump(): Promise<void> }).pump()
    assert.deepEqual(downloaded, ['img/shown.png', 'img/other.png'])
  } finally {
    ;(vault.client as { status: string }).status = 'offline'
  }
})

test('crash-safe save: crashing before or after writing .md never loses or duplicates edits on restart', async () => {
  // 1) Crash between step 1 (writeState with prevDisk hash) and step 2 (writing .md)
  const id = vault.newNote('', 'note')
  vault.replaceText(id, 'Hello')
  await vault.saveAll()
  const path = pathOf(id)!
  assert.equal(disk.get(path), 'Hello')

  // Simulate peer already receiving the Yjs edit 'Hello world' before the local crash.
  vault.replaceText(id, 'Hello world')
  const peerDoc = new Y.Doc()
  Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(vault.doc(id)!))

  // Force api.write to fail after step 1 wrote the new Yjs state (simulating power loss before .md flush).
  onWrite = (p) => {
    if (p === path) throw new Error('simulated crash before .md write')
  }
  try {
    await vault.saveAll()
  } finally {
    onWrite = null
  }
  assert.equal(disk.get(path), 'Hello') // disk still has pre-edit text

  // Restart into a fresh Vault instance reading the same disk + state.
  const v2 = new Vault({ vaultPath: 'X:/v', serverUrl: 'http://127.0.0.1:9', vaultId: 'test', userName: 'Алиса' })
  await v2.start()
  try {
    // Disk still held 'Hello' (matching prevDisk hash), so load() kept 'Hello world' and did NOT revert or duplicate.
    assert.equal(v2.text(id), 'Hello world')
    Y.applyUpdate(v2.doc(id)!, Y.encodeStateAsUpdate(peerDoc), 'remote')
    assert.equal(v2.text(id), 'Hello world') // zero duplication on CRDT merge!
    await v2.saveAll()
    assert.equal(disk.get(path), 'Hello world') // .md flushed cleanly on recovery

    // 2) Crash between step 2 (writing .md) and step 3 (confirming disk hash in state).
    v2.replaceText(id, 'Hello world!')
    const peerDoc2 = new Y.Doc()
    Y.applyUpdate(peerDoc2, Y.encodeStateAsUpdate(v2.doc(id)!))
    let stateWrites = 0
    onWriteState = (wid) => {
      if (wid === id && ++stateWrites === 2) throw new Error('simulated crash after .md write')
    }
    try {
      await v2.saveAll()
    } finally {
      onWriteState = null
    }
    assert.equal(disk.get(path), 'Hello world!')
  } finally {
    v2.stop()
  }

  const v3 = new Vault({ vaultPath: 'X:/v', serverUrl: 'http://127.0.0.1:9', vaultId: 'test', userName: 'Алиса' })
  await v3.start()
  try {
    assert.equal(v3.text(id), 'Hello world!')
    // 3) Real external edit while closed still applies cleanly.
    await v3.saveAll()
  } finally {
    v3.stop()
  }
  disk.set(path, 'Edited externally while closed')
  const v4 = new Vault({ vaultPath: 'X:/v', serverUrl: 'http://127.0.0.1:9', vaultId: 'test', userName: 'Алиса' })
  await v4.start()
  try {
    assert.equal(v4.text(id), 'Edited externally while closed')
    // Legacy raw Yjs update without envelope header still decodes cleanly.
    const raw = Y.encodeStateAsUpdate(v4.doc(id)!)
    assert.equal(decodeDocState(raw).hasDisk, null)
    const wrapped = encodeDocState(v4.doc(id)!, null)
    assert.equal(decodeDocState(wrapped).hasDisk, false)
  } finally {
    v4.stop()
  }
})

test('external folder rename (while running and while closed) preserves note ids and Yjs history', async () => {
  // Pure matcher handles empty notes and nested subfolders inside a renamed folder.
  const m = matchExternalRenames(
    [
      { id: '1', path: 'Old/Empty.md', isAttachment: false, key: '' },
      { id: '2', path: 'Old/Sub/Note.md', isAttachment: false, key: 'Body' },
    ],
    [
      { path: 'New/Empty.md', isAttachment: false, key: '' },
      { path: 'New/Sub/Note.md', isAttachment: false, key: 'Body' },
    ],
  )
  assert.equal(m.matched.get('1'), 'New/Empty.md')
  assert.equal(m.matched.get('2'), 'New/Sub/Note.md')
  assert.deepEqual(m.folderRenames, [['Old/', 'New/']])

  // Live external folder rename via watcher directory event.
  const idA = vault.newNote('Proj/', 'note')
  const idB = vault.newNote('Proj/Sub/', 'note')
  vault.replaceText(idA, 'Alpha content')
  vault.replaceText(idB, 'Beta content')
  vault.createFolder('Proj/Empty/')
  await vault.saveAll()
  const oldA = pathOf(idA)!
  const oldB = pathOf(idB)!
  const docA = vault.doc(idA)!

  // Simulate Windows Explorer renaming Proj -> RenamedProj directly on disk.
  const newA = oldA.replace(/^Proj\//, 'RenamedProj/')
  const newB = oldB.replace(/^Proj\//, 'RenamedProj/')
  disk.set(newA, disk.get(oldA)!)
  disk.delete(oldA)
  disk.set(newB, disk.get(oldB)!)
  disk.delete(oldB)

  emitDiskChange('Proj/')
  emitDiskChange('RenamedProj/')
  await wait(350) // wait past 250 ms reconcile debounce

  assert.equal(pathOf(idA), newA)
  assert.equal(pathOf(idB), newB)
  assert.equal(vault.doc(idA), docA) // exact same Y.Doc instance & history preserved
  assert.equal(vault.folders.has('RenamedProj/Empty/'), true)
  assert.equal(vault.folders.has('Proj/Empty/'), false)

  // External folder rename while the app was closed.
  await vault.saveAll()
  const closedA = newA.replace(/^RenamedProj\//, 'ClosedProj/')
  const closedB = newB.replace(/^RenamedProj\//, 'ClosedProj/')
  disk.set(closedA, disk.get(newA)!)
  disk.delete(newA)
  disk.set(closedB, disk.get(newB)!)
  disk.delete(newB)

  const restarted = new Vault({ vaultPath: 'X:/v', serverUrl: 'http://127.0.0.1:9', vaultId: 'test', userName: 'Алиса' })
  await restarted.start()
  try {
    assert.equal(restarted.entry(idA)?.path, closedA)
    assert.equal(restarted.entry(idB)?.path, closedB)
    assert.equal(restarted.text(idA), 'Alpha content')
    assert.equal(restarted.text(idB), 'Beta content')
    assert.equal(restarted.folders.has('ClosedProj/Empty/'), true)
    assert.equal(restarted.trashed().some((t) => t.id === idA || t.id === idB), false)
  } finally {
    restarted.stop()
  }
})

test('onResume firing while onClosing saveAll is in flight does not leave SyncClient stopped', async () => {
  const id = vault.newNote('', 'note')
  vault.replaceText(id, 'before rapid pause/resume')
  let stopped = 0
  let resumed = 0
  const origStop = vault.client.stop.bind(vault.client)
  const origResume = vault.client.resume.bind(vault.client)
  vault.client.stop = () => (stopped++, origStop())
  vault.client.resume = () => (resumed++, origResume())
  // Hold the first writeState until onResume has already fired (simulating Android onPause -> onNewIntent -> onResume).
  let releaseWrite!: () => void
  let held = false
  const origWriteState = fake.writeState
  fake.writeState = async (wid, bytes) => {
    if (wid === id && !held) {
      held = true
      await new Promise<void>((r) => (releaseWrite = r))
    }
    return origWriteState(wid, bytes)
  }
  try {
    const closePromise = vaultClosing()
    await wait(10)
    vaultResuming()
    releaseWrite()
    await closePromise
    assert.equal(resumed, 1)
    assert.equal(stopped, 0)
  } finally {
    fake.writeState = origWriteState
    vault.client.stop = origStop
    vault.client.resume = origResume
  }
})

test('Vault smart relink: renameFolder/rename update .base filters, folder note, and renameHeading updates Markdown + .canvas subpaths', async () => {
  const { canvasNodes } = await import('../../shared/canvas.ts')
  // Create folder note Projects/Projects.md, Projects/Spec.md, Projects/Board.base, Ref.md, and Map.canvas
  const folderNoteRes = vault.createAt('Projects/Projects.md', '# Projects\n')
  const specRes = vault.createAt('Projects/Spec.md', '# Overview\nJump [[#Overview]]\n')
  const baseRes = vault.createAt(
    'Projects/Board.base',
    'filters:\n  and:\n    - file.inFolder("Projects")\n    - file.hasLink("Spec")\nviews:\n  - type: table\n    name: Main\n',
  )
  const refRes = vault.createAt('Ref.md', 'See [[Spec#Overview]] and ![[Spec#Overview]]\n```base\nfilters: file.inFolder("Projects")\n```\n')
  const canvasRes = vault.createAt(
    'Map.canvas',
    JSON.stringify({
      nodes: [{ id: 'n1', type: 'file', x: 0, y: 0, width: 200, height: 100, file: 'Projects/Spec.md', subpath: '#Overview' }],
      edges: [],
    }),
  )
  assert.ok('id' in folderNoteRes && 'id' in specRes && 'id' in baseRes && 'id' in refRes && 'id' in canvasRes)

  // 1. renameFolder renames folder note (Projects/Projects.md -> Work/Work.md), updates .base, ```base```, and .canvas node.file
  assert.equal(vault.renameFolder('Projects/', 'Work/'), null)
  assert.equal(vault.entry(folderNoteRes.id)?.path, 'Work/Work.md')
  assert.ok(vault.text(baseRes.id).includes('file.inFolder("Work")'))
  assert.ok(vault.text(refRes.id).includes('filters: file.inFolder("Work")'))
  assert.equal(canvasNodes(vault.doc(canvasRes.id)!).get('n1')?.file, 'Work/Spec.md')

  // 2. rename note updates .base file.hasLink, Markdown links, and .canvas node.file
  assert.equal(vault.rename(specRes.id, 'Work/Design.md'), null)
  assert.ok(vault.text(baseRes.id).includes('file.hasLink("Design")'))
  assert.equal(canvasNodes(vault.doc(canvasRes.id)!).get('n1')?.file, 'Work/Design.md')

  // 3. renameHeading updates heading, same-note link, cross-note links, and .canvas file node subpath
  const res = vault.renameHeading(specRes.id, 0, 'Summary')
  assert.ok(res && res.updatedLinks >= 4)
  assert.ok(vault.text(specRes.id).includes('# Summary'))
  assert.ok(vault.text(specRes.id).includes('[[#Summary]]'))
  assert.ok(vault.text(refRes.id).includes('[[Design#Summary]]'))
  assert.ok(vault.text(refRes.id).includes('![[Design#Summary]]'))
  assert.equal(canvasNodes(vault.doc(canvasRes.id)!).get('n1')?.subpath, '#Summary')
})
