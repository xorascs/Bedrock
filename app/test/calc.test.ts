import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeCalc } from '../../shared/calc.ts'
import { evaluate, type Env } from '../src/renderer/src/bases/expr.ts'

const env = { row: { path: '', ctime: 0, mtime: 0, size: 0, tags: [], links: [], embeds: [], props: {} }, formula: () => null, resolve: () => null, backlinks: () => [], file: () => undefined } as Env

test('^ is power, right-associative, above unary minus; math functions', () => {
  assert.equal(evaluate('2 ^ 3 * 10', env), 80)
  assert.equal(evaluate('2 ^ 3 ^ 2', env), 512)
  assert.equal(evaluate('-2 ^ 2', env), -4)
  assert.equal(evaluate('round(50 * 1.15 ^ 3)', env), 76)
  assert.equal(evaluate('round(3.14159, 2) + floor(1.9) + sqrt(16)', env), 8.14)
})

test('calc: range, constants, computed columns, prev, sums', () => {
  const r = computeCalc(`
# XP curve
level: 1..4
k: 100
xp = level ^ 2 * k
total = (prev.total || 0) + xp
sum: xp
`)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.columns, ['level', 'xp', 'total'])
  assert.deepEqual(r.rows, [[1, 100, 100], [2, 400, 500], [3, 900, 1400], [4, 1600, 3000]])
  assert.deepEqual(r.sums, [null, 3000, null])
})

test('calc: lists zip, step, Cyrillic names, errors reported', () => {
  const r = computeCalc('предмет: ["Обычный", "Редкий"]\nшанс: [70, 30]\nsum: шанс')
  assert.deepEqual(r.rows, [['Обычный', 70], ['Редкий', 30]])
  assert.deepEqual(r.sums, [null, 100])
  assert.deepEqual(computeCalc('x: 0..10 step 5').rows, [[0], [5], [10]])
  const bad = computeCalc('a: 1..3\nb = nope(a)\nэто не строка')
  assert.equal(bad.errors.length, 2)
  assert.deepEqual(bad.rows.map((r) => r[1]), [null, null, null])
})

test('calc: chart columns and CSV', async () => {
  const { toCsv } = await import('../../shared/calc.ts')
  const r = computeCalc('item: ["Меч, стальной", "Щит"]\ncost: [10, 2.5]\nchart: cost, nope')
  assert.deepEqual(r.chart, ['cost'])
  assert.equal(r.errors.length, 1)
  assert.equal(toCsv(r), 'item,cost\r\n"Меч, стальной",10\r\nЩит,2.5\r\n')
})

test('table formulas: refs, ranges, chains, errors, cycles', async () => {
  const { evalTable } = await import('../../shared/tableFormulas.ts')
  const out = evalTable([
    ['Lvl', 'Cost', 'Next'],
    ['1', '100', '=B2 * 1.5'],
    ['2', '=C2', '=round(B3 * 1.15)'],
    ['Σ', '=sum(B2:B3)', '=avg(C2:C3)'],
    ['x', '=nope(', '=B6'],
    ['y', '=C5', '="A1"'],
  ])
  assert.deepEqual(out[1], ['1', '100', '150'])
  assert.deepEqual(out[2], ['2', '150', '173'])
  assert.deepEqual(out[3], ['Σ', '250', '161.5'])
  assert.equal(out[4][1], '#ERR')
  assert.equal(out[4][2], '#CYCLE')
  assert.equal(out[5][2], 'A1')
})
