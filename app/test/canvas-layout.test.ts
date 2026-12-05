import assert from 'node:assert/strict'
import { test } from 'node:test'
import { align, arrange, distribute, snap } from '../src/renderer/src/canvasLayout.ts'

const boxes = [
  { id: 'a', x: 0, y: 0, width: 100, height: 50 },
  { id: 'b', x: 300, y: 100, width: 50, height: 100 },
  { id: 'c', x: 120, y: 400, width: 200, height: 20 },
]
const obj = (m: Map<string, { x: number; y: number }>) => Object.fromEntries(m)

test('align', () => {
  assert.deepEqual(obj(align(boxes, 'left')), { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, c: { x: 0, y: 400 } })
  assert.deepEqual(obj(align(boxes, 'right')), { a: { x: 250, y: 0 }, b: { x: 300, y: 100 }, c: { x: 150, y: 400 } })
  assert.deepEqual(obj(align(boxes, 'bottom')), { a: { x: 0, y: 370 }, b: { x: 300, y: 320 }, c: { x: 120, y: 400 } })
  assert.deepEqual(obj(align(boxes, 'hcenter')), { a: { x: 125, y: 0 }, b: { x: 150, y: 100 }, c: { x: 75, y: 400 } })
  assert.deepEqual(obj(align(boxes, 'vcenter')), { a: { x: 0, y: 185 }, b: { x: 300, y: 160 }, c: { x: 120, y: 200 } })
})

test('distribute keeps the ends and evens the gaps', () => {
  // x: a 0..100, c 120..320, b 300..350 -> span 350, sizes 350, gap 0
  assert.deepEqual(obj(distribute(boxes, 'x')), { a: { x: 0, y: 0 }, c: { x: 100, y: 400 }, b: { x: 300, y: 100 } })
  // y: a 0..50, b 100..200, c 400..420 -> span 420, sizes 170, gap 125
  assert.deepEqual(obj(distribute(boxes, 'y')), { a: { x: 0, y: 0 }, b: { x: 300, y: 175 }, c: { x: 120, y: 400 } })
  assert.deepEqual(obj(distribute(boxes.slice(0, 2), 'x')), { a: { x: 0, y: 0 }, b: { x: 300, y: 100 } }) // two cards: nothing to even
})

test('arrange as row, column, grid', () => {
  assert.deepEqual(obj(arrange(boxes, 'row', 10)), { a: { x: 0, y: 0 }, c: { x: 110, y: 0 }, b: { x: 320, y: 0 } })
  assert.deepEqual(obj(arrange(boxes, 'column', 10)), { a: { x: 0, y: 0 }, b: { x: 0, y: 60 }, c: { x: 0, y: 170 } })
  const four = [...boxes, { id: 'd', x: 0, y: 500, width: 10, height: 10 }]
  // 2 columns; cell = widest 200 + 10, tallest 100 + 10
  assert.deepEqual(obj(arrange(four, 'grid', 10)), { a: { x: 0, y: 0 }, b: { x: 210, y: 0 }, c: { x: 0, y: 110 }, d: { x: 210, y: 110 } })
})

test('snap: to other cards first, then to the grid', () => {
  const others = [{ id: 'o', x: 200, y: 200, width: 100, height: 100 }]
  // left edge 3px from the other card's left edge; y far from everything -> grid
  assert.deepEqual(snap({ x: 197, y: 33, width: 50, height: 50 }, others, { grid: 20, objects: true, threshold: 8 }), { x: 200, y: 40 })
  // right edge (x + 50) lines up with the other's centre 250
  assert.deepEqual(snap({ x: 203, y: 0, width: 50, height: 50 }, others, { objects: true, threshold: 8 }), { x: 200, y: 0 })
  assert.deepEqual(snap({ x: 196, y: 41, width: 10, height: 10 }, others, { grid: 20, threshold: 8 }), { x: 200, y: 40 })
  assert.deepEqual(snap({ x: 13.4, y: 7.6, width: 10, height: 10 }, others, { threshold: 8 }), { x: 13, y: 8 }) // snapping off
})
