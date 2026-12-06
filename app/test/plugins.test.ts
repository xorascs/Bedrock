import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeHash, parseHeader, pluginId, pluginState, setEnabled } from '../src/renderer/src/pluginModel.ts'

test('code hash is stable and changes with the code', () => {
  const code = 'export default (api) => api.notice("hi")'
  assert.equal(codeHash(code), codeHash(code))
  assert.notEqual(codeHash(code), codeHash(code + ' '))
  assert.notEqual(codeHash(''), codeHash(' '))
  assert.match(codeHash('Привет'), /^[0-9a-z]+$/)
})

test('enabled state: on for the confirmed code, changed after an edit, off when disabled', () => {
  let enabled = setEnabled({}, 'tasks', 'v1')
  assert.equal(pluginState(enabled, 'tasks', 'v1'), 'on')
  assert.equal(pluginState(enabled, 'tasks', 'v2'), 'changed')
  assert.equal(pluginState(enabled, 'other', 'v1'), 'off')
  enabled = setEnabled(enabled, 'tasks', 'v2')
  assert.equal(pluginState(enabled, 'tasks', 'v2'), 'on')
  const before = enabled
  enabled = setEnabled(enabled, 'tasks', null)
  assert.equal(pluginState(enabled, 'tasks', 'v2'), 'off')
  assert.equal(pluginState(before, 'tasks', 'v2'), 'on') // not mutated
})

test('header: leading // @key lines only', () => {
  const code = [
    '// @name Счётчик задач',
    '// @version 1.2.0',
    '//   @author  Иван  ',
    '// just a comment',
    '// @unknown x',
    '',
    '// @description Считает задачи',
    'export default () => {}',
    '// @name Later',
  ].join('\r\n')
  assert.deepEqual(parseHeader(code), { name: 'Счётчик задач', version: '1.2.0', author: 'Иван', description: 'Считает задачи' })
  assert.deepEqual(parseHeader('export default () => {}\n// @name X'), {})
})

test('plugin id from a name', () => {
  assert.equal(pluginId('Счётчик задач!'), 'счётчик-задач')
  assert.equal(pluginId('  My Plugin 2 '), 'my-plugin-2')
  assert.equal(pluginId('***'), 'plugin')
})

test('CSS snippets enabled state is isolated per vault with legacy fallback', async () => {
  const store = new Map<string, string>([['bedrock.snippets.enabled', JSON.stringify(['legacy-css'])]])
  const prev = (globalThis as Record<string, unknown>).localStorage
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
  try {
    const { enabledSnippets, setSnippetEnabled } = await import('../src/renderer/src/snippets.ts')
    assert.deepEqual(enabledSnippets('vault-a'), ['legacy-css'])
    setSnippetEnabled('vault-a', 'wide', true)
    assert.deepEqual(enabledSnippets('vault-a'), ['legacy-css', 'wide'])
    assert.deepEqual(enabledSnippets('vault-b'), ['legacy-css'])
    setSnippetEnabled('vault-b', 'legacy-css', false)
    setSnippetEnabled('vault-b', 'compact', true)
    assert.deepEqual(enabledSnippets('vault-a'), ['legacy-css', 'wide'])
    assert.deepEqual(enabledSnippets('vault-b'), ['compact'])
  } finally {
    ;(globalThis as Record<string, unknown>).localStorage = prev
  }
})

test('lucide icon resolver maps common icons, Obsidian aliases, and lazy rare icons', async () => {
  const { iconByName, resolveIcon } = await import('../src/renderer/src/lucideIcons.ts')
  const { Calendar, CalendarCheck, Puzzle, Settings } = await import('lucide')
  assert.equal(iconByName('calendar'), Calendar)
  assert.equal(iconByName('lucide-calendar-with-checkmark'), CalendarCheck)
  assert.equal(iconByName('gear'), Settings)
  // Rare icon not in the static table: falls back to Puzzle synchronously, resolves asynchronously.
  const loaded = await new Promise<unknown>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out waiting for lazy lucide icon')), 5000)
    assert.equal(iconByName('airplay', (icon) => (clearTimeout(t), resolve(icon))), Puzzle)
  })
  assert.ok(Array.isArray(loaded))
  assert.equal(await resolveIcon('airplay'), loaded)
  assert.equal(await resolveIcon('definitely-not-an-icon-xyz'), null)
})
