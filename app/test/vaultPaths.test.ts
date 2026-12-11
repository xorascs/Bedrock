// Paths from the network, checked before they touch the disk (desktop main process and the Android app alike).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { vaultPathOk } from '../src/main/vaultPaths.ts'
import { pacToRules } from '../src/main/proxy.ts'

test('proxy: system PAC answers become setProxy rules; direct or unknown leaves the system setting', () => {
  assert.equal(pacToRules('PROXY 127.0.0.1:10809'), 'http://127.0.0.1:10809')
  assert.equal(pacToRules('SOCKS5 127.0.0.1:10808; DIRECT'), 'socks5://127.0.0.1:10808,direct://')
  assert.equal(pacToRules('HTTPS proxy.corp:443;PROXY b:8080'), 'https://proxy.corp:443,http://b:8080')
  assert.equal(pacToRules('DIRECT'), '')
  assert.equal(pacToRules(''), '')
  assert.equal(pacToRules('QUIC x:1'), '')
})

test('vault paths: notes and attachments pass, escapes and odd names do not', () => {
  for (const ok of ['Note.md', 'Папка/Заметка.md', 'img/pic.png', 'a b/c.canvas']) assert.equal(vaultPathOk(ok, false), true, ok)
  for (const bad of ['../x.md', 'a/../../x.md', './x.md', 'a//b.md', '/abs.md', 'a\\b.md', 'x.md\0', '', 'a/', 'tool.exe', 'run.apk', 42, null]) {
    assert.equal(vaultPathOk(bad, true), false, String(bad))
  }
  assert.equal(vaultPathOk('notes.txt', false), false) // only synced types unless "all file types" is on
  assert.equal(vaultPathOk('notes.txt', true), true)
})
