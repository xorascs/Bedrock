import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hunks, lineDiff } from '../src/renderer/src/linediff.ts'

const show = (before: string, after: string) => lineDiff(before, after).map((l) => l.kind + l.text)

test('marks removed and added lines, keeps the rest', () => {
  assert.deepEqual(show('a\nb\nc', 'a\nB\nc\nd'), [' a', '-b', '+B', ' c', '+d'])
  assert.deepEqual(show('', 'hello'), ['-', '+hello'])
  assert.deepEqual(show('same', 'same'), [' same'])
  assert.deepEqual(show('x\ny\nz', 'y'), ['-x', ' y', '-z'])
})

test('line numbers on both sides', () => {
  const d = lineDiff('a\nb\nc', 'a\nc')
  assert.deepEqual(d.map((l) => [l.kind, l.a, l.b]), [[' ', 1, 1], ['-', 2, undefined], [' ', 3, 2]])
})

test('hunks keep three lines of context and split far-apart changes', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')
  const after = before.replace('line 2\n', 'line two\n').replace('line 18', 'line eighteen')
  const h = hunks(lineDiff(before, after))
  assert.equal(h.length, 2)
  assert.deepEqual(h[0].map((l) => l.kind + l.text), [' line 1', '-line 2', '+line two', ' line 3', ' line 4', ' line 5'])
  assert.equal(h[1].filter((l) => l.kind === ' ').length, 5) // 3 before line 18, 2 after (the file ends)
})
