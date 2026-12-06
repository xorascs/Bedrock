// Paths from the network, checked before they touch the disk (desktop main process and the Android app alike).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { vaultPathOk } from '../src/main/vaultPaths.ts'

test('vault paths: notes and attachments pass, escapes and odd names do not', () => {
  for (const ok of ['Note.md', 'Папка/Заметка.md', 'img/pic.png', 'a b/c.canvas']) assert.equal(vaultPathOk(ok, false), true, ok)
  for (const bad of ['../x.md', 'a/../../x.md', './x.md', 'a//b.md', '/abs.md', 'a\\b.md', 'x.md\0', '', 'a/', 'tool.exe', 'run.apk', 42, null]) {
    assert.equal(vaultPathOk(bad, true), false, String(bad))
  }
  assert.equal(vaultPathOk('notes.txt', false), false) // only synced types unless "all file types" is on
  assert.equal(vaultPathOk('notes.txt', true), true)
})
