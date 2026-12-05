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
