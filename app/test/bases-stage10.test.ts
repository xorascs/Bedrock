import assert from 'node:assert/strict'
import { test } from 'node:test'
import { display, evaluate, Rich, type Env } from '../../shared/expr.ts'
import { toCsv } from '../../shared/calc.ts'
import { toUnityJson } from '../../shared/unityExport.ts'
import { propertyOptions, safeNoteName } from '../src/renderer/src/bases/base.ts'

const env = { row: { path: '', ctime: 0, mtime: 0, size: 0, tags: [], links: [], embeds: [], props: { done: 3, total: 4 } }, formula: () => null, resolve: () => null, backlinks: () => [], file: () => undefined } as Env

test('bar(done, total, label?): clamped share, safe on zero / NaN, shows as a percentage', () => {
  const b = evaluate('bar(done, total)', env) as Rich
  assert.ok(b instanceof Rich)
  assert.equal(b.kind, 'bar')
  assert.equal(b.value, 0.75)
  assert.equal(b.src, '3 / 4')
  assert.equal(display(b), '75%')
  assert.equal((evaluate('bar(5, 4, "готово")', env) as Rich).value, 1)
  assert.equal((evaluate('bar(5, 4, "готово")', env) as Rich).src, 'готово')
  assert.equal((evaluate('bar(-1, 4)', env) as Rich).value, 0)
  assert.equal((evaluate('bar(1, 0)', env) as Rich).value, 0)
  assert.equal((evaluate('bar("x", 4)', env) as Rich).value, 0)
  assert.equal((evaluate('bar(1, -2)', env) as Rich).value, 0)
  // a bar's text in exports is its percentage, never markup
  assert.equal(toCsv({ columns: ['p'], rows: [[display(b)]] }), 'p\r\n75%\r\n')
  assert.deepEqual(JSON.parse(toUnityJson({ columns: ['p'], rows: [[display(b)]] })).items, [{ p: '75%' }])
})

test('properties.<k>.options and record names', () => {
  const config = { views: [], properties: { status: { options: ['todo', 'done', 3, '', null, 'todo'] }, 'note.rarity': { displayName: 'Редкость', options: ['common'] }, plain: { displayName: 'x' } } } as never
  assert.deepEqual(propertyOptions(config, 'note.status'), ['todo', 'done', '3'])
  assert.deepEqual(propertyOptions(config, 'note.rarity'), ['common'])
  assert.equal(propertyOptions(config, 'note.plain'), null)
  assert.equal(safeNoteName('  ../Меч: стальной [[x]]#1  '), '-Меч- стальной --x---1')
  assert.equal(safeNoteName('...'), '')
  assert.equal(safeNoteName('a'.repeat(200)).length, 120)
})
