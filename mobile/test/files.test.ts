// Unit tests for mobile/src/files.ts against an in-memory fake Capacitor Filesystem.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createFiles, type FilesystemLike, fromBase64, sha256, toBase64 } from '../src/files.ts'

type Entry = { kind: 'file'; data: string; encoding?: string; size: number; ctime: number; mtime: number } | { kind: 'dir' }

/** In-memory Capacitor Filesystem matching Directory.Data semantics & error messages. */
function fakeFs() {
  const entries = new Map<string, Entry>([['', { kind: 'dir' }]])
  let now = 1_700_000_000_000
  const norm = (p: string) => p.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/')
  const ensureParents = (p: string) => {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (!entries.has(dir)) entries.set(dir, { kind: 'dir' })
    }
  }
  const fs: FilesystemLike = {
    getUri: async ({ path }) => ({ uri: `file:///data/user/0/app.bedrock/files${path ? `/${norm(path)}` : ''}` }),
    readFile: async ({ path, encoding }) => {
      const p = norm(path)
      const e = entries.get(p)
      if (!e || e.kind !== 'file') throw new Error(`File does not exist: ${p}`)
      if (encoding && !e.encoding) return { data: Buffer.from(e.data, 'base64').toString('utf8') }
      if (!encoding && e.encoding) return { data: Buffer.from(e.data, 'utf8').toString('base64') }
      return { data: e.data }
    },
    writeFile: async ({ path, data, encoding }) => {
      const p = norm(path)
      ensureParents(p)
      const text = typeof data === 'string' ? data : ''
      const size = encoding ? Buffer.byteLength(text, 'utf8') : Buffer.from(text, 'base64').length
      const prev = entries.get(p)
      const t = ++now
      entries.set(p, { kind: 'file', data: text, encoding, size, ctime: prev?.kind === 'file' ? prev.ctime : t, mtime: t })
      return { uri: `file:///data/user/0/app.bedrock/files/${p}` }
    },
    readdir: async ({ path }) => {
      const p = norm(path)
      const dir = entries.get(p)
      if (!dir || dir.kind !== 'dir') throw new Error(`Directory does not exist: ${p}`)
      const prefix = p ? `${p}/` : ''
      const files: { name: string; type: 'file' | 'directory'; size: number; ctime: number; mtime: number; uri: string }[] = []
      for (const [k, v] of entries) {
        if (!k || !k.startsWith(prefix)) continue
        const rest = k.slice(prefix.length)
        if (!rest || rest.includes('/')) continue
        files.push({
          name: rest,
          type: v.kind === 'dir' ? 'directory' : 'file',
          size: v.kind === 'file' ? v.size : 0,
          ctime: v.kind === 'file' ? v.ctime : 0,
          mtime: v.kind === 'file' ? v.mtime : 0,
          uri: `file:///data/user/0/app.bedrock/files/${k}`,
        })
      }
      return { files }
    },
    stat: async ({ path }) => {
      const p = norm(path)
      const e = entries.get(p)
      if (!e) throw new Error(`File does not exist: ${p}`)
      return {
        name: p.slice(p.lastIndexOf('/') + 1),
        type: e.kind === 'dir' ? 'directory' : 'file',
        size: e.kind === 'file' ? e.size : 0,
        ctime: e.kind === 'file' ? e.ctime : 0,
        mtime: e.kind === 'file' ? e.mtime : 0,
        uri: `file:///data/user/0/app.bedrock/files/${p}`,
      }
    },
    rename: async ({ from, to }) => {
      const f = norm(from)
      const t = norm(to)
      const e = entries.get(f)
      if (!e) throw new Error(`File does not exist: ${f}`)
      ensureParents(t)
      entries.delete(f)
      entries.set(t, e)
    },
    deleteFile: async ({ path }) => {
      const p = norm(path)
      if (!entries.delete(p)) throw new Error(`File does not exist: ${p}`)
    },
    rmdir: async ({ path, recursive }) => {
      const p = norm(path)
      const prefix = `${p}/`
      if (recursive) {
        let removed = entries.delete(p)
        for (const k of [...entries.keys()]) {
          if (k.startsWith(prefix)) {
            entries.delete(k)
            removed = true
          }
        }
        if (!removed) throw new Error(`Directory does not exist: ${p}`)
        return
      }
      for (const k of entries.keys()) if (k.startsWith(prefix)) throw new Error('Directory not empty')
      if (!entries.delete(p)) throw new Error(`Directory does not exist: ${p}`)
    },
  }
  return { fs, entries }
}

test('mobile files bridge: text, binary, SHA-256, stats, and URL encoding on fake Filesystem', async () => {
  const { fs } = fakeFs()
  const m = createFiles(fs, (u) => u.replace('file://', 'https://localhost/_capacitor_file_'))
  await m.openVault('v1')

  assert.equal(await m.vaultFiles.read('Missing.md'), null)
  await m.vaultFiles.write('Заметки/Привет мир.md', '# Привет\nСтрока 2')
  assert.equal(await m.vaultFiles.read('Заметки/Привет мир.md'), '# Привет\nСтрока 2')

  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 255])
  assert.deepEqual(fromBase64(await toBase64(png)), png)
  await m.vaultFiles.writeBytes('img/pic.png', png)
  assert.deepEqual(await m.vaultFiles.readBytes('img/pic.png'), png)

  const info = await m.vaultFiles.fileInfo('img/pic.png')
  assert.deepEqual(info, { hash: createHash('sha256').update(png).digest('hex'), size: png.length })
  assert.equal(await sha256(png), info!.hash)

  const list = (await m.vaultFiles.list()).sort()
  assert.deepEqual(list, ['img/pic.png', 'Заметки/Привет мир.md'])
  const stats = await m.vaultFiles.stats()
  assert.equal(stats['img/pic.png'].size, png.length)

  assert.equal(
    m.vaultFiles.url('Заметки/Привет мир.md'),
    'https://localhost/_capacitor_file_/data/user/0/app.bedrock/files/vaults/v1/files/%D0%97%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8/%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82%20%D0%BC%D0%B8%D1%80.md',
  )
})

test('mobile files bridge: enforces vault path rules and allFileTypes toggle', async () => {
  const { fs, entries } = fakeFs()
  const m = createFiles(fs, (u) => u)
  await assert.rejects(() => m.openVault('../evil'), /Refused vault id/)
  await m.openVault('v1')

  for (const bad of ['../escape.md', '/abs.md', '.secret.md', 'a/.hidden/n.md', 'run.exe', 'app.apk', 'bad\\path.md', '']) {
    await assert.rejects(() => m.vaultFiles.write(bad, 'x'), /Refused path/, bad)
  }
  await assert.rejects(() => m.vaultFiles.write('plain.txt', 'hello'), /Refused path/)
  m.setAllTypes(true)
  await m.vaultFiles.write('plain.txt', 'hello')
  assert.equal(await m.vaultFiles.read('plain.txt'), 'hello')
  await assert.rejects(() => m.vaultFiles.write('virus.apk', 'x'), /Refused path/)

  // hidden files & .obsidian never leak into vaultFiles.list()
  entries.set('vaults/v1/files/.obsidian/app.json', { kind: 'file', data: '{}', encoding: 'utf8', size: 2, ctime: 1, mtime: 1 })
  entries.set('vaults/v1/files/.obsidian', { kind: 'dir' })
  assert.deepEqual(await m.vaultFiles.list(), ['plain.txt'])
})

test('mobile files bridge: rename refuses overwrite and prunes empty folders on move/trash', async () => {
  const { fs, entries } = fakeFs()
  const m = createFiles(fs, (u) => u)
  await m.openVault('v1')

  await m.vaultFiles.write('Deep/Sub/A.md', 'alpha')
  await m.vaultFiles.write('B.md', 'beta')
  await assert.rejects(() => m.vaultFiles.rename('Deep/Sub/A.md', 'B.md'), /already exists/)
  assert.equal(await m.vaultFiles.read('B.md'), 'beta')

  await m.vaultFiles.rename('Deep/Sub/A.md', 'Moved/A.md')
  assert.equal(await m.vaultFiles.read('Deep/Sub/A.md'), null)
  assert.equal(await m.vaultFiles.read('Moved/A.md'), 'alpha')
  assert.equal(entries.has('vaults/v1/files/Deep/Sub'), false)
  assert.equal(entries.has('vaults/v1/files/Deep'), false)

  await m.vaultFiles.trash('Moved/A.md')
  assert.equal(await m.vaultFiles.read('Moved/A.md'), null)
  assert.equal(entries.has('vaults/v1/files/Moved'), false)
  await m.vaultFiles.trash('DoesNotExist.md') // missing file does not throw
})

test('mobile files bridge: Yjs state files and .obsidian access rules', async () => {
  const { fs, entries } = fakeFs()
  const m = createFiles(fs, (u) => u)
  await m.openVault('v1')

  const state = new Uint8Array([1, 2, 3, 4, 5])
  assert.equal(await m.vaultState.read('doc-1'), null)
  await m.vaultState.write('doc-1', state)
  assert.deepEqual(await m.vaultState.read('doc-1'), state)
  await m.vaultState.delete('doc-1')
  assert.equal(await m.vaultState.read('doc-1'), null)
  await assert.rejects(() => m.vaultState.read('../escape'), /Refused id/)

  // .obsidian: null until created
  assert.equal(await m.obsidianFiles.list(''), null)
  assert.deepEqual(await m.obsidianFiles.list('themes'), [])

  await m.obsidianFiles.write('app.json', '{"vimMode":true}\n')
  await m.obsidianFiles.write('snippets/wide.css', 'body{}')
  await m.obsidianFiles.write('plugins/demo/data.json', '{"a":1}')
  // simulate imported read-only plugin code & theme
  entries.set('vaults/v1/files/.obsidian/plugins/demo/main.js', { kind: 'file', data: 'module.exports={}', encoding: 'utf8', size: 17, ctime: 1, mtime: 1 })
  entries.set('vaults/v1/files/.obsidian/plugins/demo', { kind: 'dir' })
  entries.set('vaults/v1/files/.obsidian/themes/Minimal/theme.css', { kind: 'file', data: ':root{}', encoding: 'utf8', size: 7, ctime: 1, mtime: 1 })
  entries.set('vaults/v1/files/.obsidian/themes/Minimal', { kind: 'dir' })
  entries.set('vaults/v1/files/.obsidian/themes', { kind: 'dir' })

  assert.equal(await m.obsidianFiles.read('app.json'), '{"vimMode":true}\n')
  assert.equal(await m.obsidianFiles.read('plugins/demo/main.js'), 'module.exports={}')
  assert.deepEqual(await m.obsidianFiles.list('snippets'), ['wide.css'])
  assert.deepEqual(await m.obsidianFiles.list('themes'), ['Minimal'])
  assert.deepEqual(await m.obsidianFiles.list('plugins'), ['demo'])

  // forbidden .obsidian operations refused
  await assert.rejects(() => m.obsidianFiles.write('plugins/demo/main.js', 'hack'), /Refused \.obsidian path/)
  await assert.rejects(() => m.obsidianFiles.write('themes/Minimal/theme.css', 'hack'), /Refused \.obsidian path/)
  await assert.rejects(() => m.obsidianFiles.read('workspace.json'), /Refused \.obsidian path/)
  await assert.rejects(() => m.obsidianFiles.remove('app.json'), /Refused \.obsidian path/)

  await m.obsidianFiles.remove('snippets/wide.css')
  assert.deepEqual(await m.obsidianFiles.list('snippets'), [])

  // Removing a vault wipes its private files/state directory and refuses further writes until another vault is opened.
  await m.vaultFiles.write('Keep.md', 'bye')
  await m.vaultState.write('doc-2', state)
  await m.deleteVault('v1')
  assert.equal([...entries.keys()].some((k) => k === 'vaults/v1' || k.startsWith('vaults/v1/')), false)
  await assert.rejects(() => m.vaultFiles.write('After.md', 'x'), /Refused path/)
  await m.deleteVault('v1') // already gone: does not throw
  await assert.rejects(() => m.deleteVault('../bad'), /Refused vault id/)

  // Concurrent writeFile(..., recursive: true) hitting Android's OS-PLUG-FILE-0011 mkdirs race retries cleanly.
  await m.openVault('v2')
  let failedOnce = false
  const origWrite = fs.writeFile
  fs.writeFile = async (opts) => {
    if (!failedOnce && opts.path.endsWith('Race.md')) {
      failedOnce = true
      throw new Error('Missing parent directory – possibly recursive=false was passed or parent directory creation failed.')
    }
    return origWrite(opts)
  }
  await m.vaultFiles.write('NewDir/Race.md', 'ok')
  assert.equal(failedOnce, true)
  assert.equal(await m.vaultFiles.read('NewDir/Race.md'), 'ok')
})
