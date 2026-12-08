import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readUnityLocalFile, resolveUnityLocalPath } from '../src/main/unityExport.ts'
import { parseBase, runView } from '../src/renderer/src/bases/base.ts'

test('Electron local Unity file reader: reads text & binary inside root, blocks traversal & symlink escape', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bedrock-unity-read-'))
  const root = join(dir, 'UnityProject')
  const outside = join(dir, 'Outside')
  await mkdir(join(root, 'Assets', 'Scripts'), { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(join(root, 'Assets', 'Scripts', 'Van.cs'), 'public class Van {}', 'utf8')
  await writeFile(join(root, 'Assets', 'Hit.wav'), new Uint8Array([82, 73, 70, 70]))
  await writeFile(join(outside, 'secret.txt'), 'secret', 'utf8')
  await symlink(outside, join(root, 'Assets', 'LinkOut'), 'junction')

  try {
    const resolved = await resolveUnityLocalPath(root, 'Assets/Scripts/Van.cs')
    assert.ok(resolved && resolved.endsWith('Van.cs'))

    const cs = await readUnityLocalFile(root, 'Assets/Scripts/Van.cs', false)
    assert.equal(cs?.text, 'public class Van {}')

    const wav = await readUnityLocalFile(root, 'Assets/Hit.wav', true)
    assert.deepEqual(wav?.bytes, new Uint8Array([82, 73, 70, 70]))
    assert.equal(wav?.size, 4)

    // Missing file -> null
    assert.equal(await readUnityLocalFile(root, 'Assets/Nope.cs', false), null)

    // Path traversal & symlink escape -> null (blocked)
    assert.equal(await resolveUnityLocalPath(root, '../Outside/secret.txt'), null)
    assert.equal(await resolveUnityLocalPath(root, '/etc/passwd'), null)
    assert.equal(await resolveUnityLocalPath(root, 'Assets/LinkOut/secret.txt'), null)
    assert.equal(await readUnityLocalFile(root, 'Assets/LinkOut/secret.txt', false), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Base source: github parses cleanly and evaluates virtual backlinks without storing assets in vault', () => {
  const { config: base } = parseBase(`source: github
views:
  - type: table
    name: Unity Assets
    order:
      - file.name
      - file.folder
      - formula.gdd_refs
formulas:
  gdd_refs: file.backlinks.length
`)
  assert.equal(base.source, 'github')
  const files = [
    { path: 'Assets/_Project/VanController.cs', ctime: 0, mtime: 0, size: 1200, tags: [], links: [], embeds: [], props: { sha: 'abc1234', documented: true } },
    { path: 'Assets/_Project/Undoc.prefab', ctime: 0, mtime: 0, size: 800, tags: [], links: [], embeds: [], props: { sha: 'def5678', documented: false } },
  ]
  const backlinksMap = new Map<string, string[]>([['Assets/_Project/VanController.cs', ['GDD/Van.md', 'GDD/Physics.md']]])
  const res = runView(base, base.views[0], {
    files,
    resolve: () => null,
    backlinks: (p: string) => backlinksMap.get(p) ?? [],
  })
  const rows = res.groups[0].rows
  assert.equal(rows.length, 2)
  const byPath = new Map(rows.map((r) => [r.file.path, r.values['formula.gdd_refs']]))
  assert.equal(byPath.get('Assets/_Project/VanController.cs'), 2)
  assert.equal(byPath.get('Assets/_Project/Undoc.prefab'), 0)
})
