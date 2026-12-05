import assert from 'node:assert/strict'
import { test } from 'node:test'
import { insertSplit, isLayout, type Layout, leaves, removePane, setSizes } from '../src/renderer/src/layout.ts'

test('splitting right, then down, then right again', () => {
  let l: Layout = { pane: 'a' }
  l = insertSplit(l, 'a', 'b', 'row')
  assert.deepEqual(l, { dir: 'row', children: [{ pane: 'a' }, { pane: 'b' }], sizes: [1, 1] })
  l = insertSplit(l, 'b', 'c', 'column') // b becomes a column of b and c
  assert.deepEqual(leaves(l), ['a', 'b', 'c'])
  l = insertSplit(l, 'a', 'd', 'row') // same direction: a sibling, a's share halved
  assert.deepEqual((l as { sizes: number[] }).sizes, [0.5, 0.5, 1])
  assert.deepEqual(leaves(l), ['a', 'd', 'b', 'c'])
  assert.ok(isLayout(l))
})

test('closing panes collapses splits', () => {
  let l: Layout | null = insertSplit(insertSplit({ pane: 'a' }, 'a', 'b', 'row'), 'b', 'c', 'column')
  l = removePane(l, 'c')
  assert.deepEqual(l, { dir: 'row', children: [{ pane: 'a' }, { pane: 'b' }], sizes: [1, 1] })
  l = removePane(l!, 'a')
  assert.deepEqual(l, { pane: 'b' })
  assert.equal(removePane(l!, 'b'), null)
})

test('resizing a nested split and rejecting broken saved layouts', () => {
  const l = insertSplit(insertSplit({ pane: 'a' }, 'a', 'b', 'row'), 'b', 'c', 'column')
  const r = setSizes(l, [1], [3, 1]) as { children: { sizes: number[] }[] }
  assert.deepEqual(r.children[1].sizes, [3, 1])
  assert.equal(isLayout({ dir: 'row', children: [{ pane: 'a' }], sizes: [1] }), false)
  assert.equal(isLayout({ dir: 'row', children: [{ pane: 'a' }, { pane: 'b' }], sizes: [1] }), false)
  assert.equal(isLayout(null), false)
})
