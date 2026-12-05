import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { applyCanvasJson, canvasNodes, canvasText, canvasToJson } from '../canvas.ts'

const file = {
  nodes: [
    { id: 'a', type: 'text', text: 'Hello', x: 0, y: 0, width: 250, height: 60 },
    { id: 'g', type: 'group', label: 'Group', x: -20, y: -20, width: 600, height: 300, color: '4' },
    { id: 'b', type: 'file', file: 'Note.md', x: 300, y: 0, width: 400, height: 300 },
  ],
  edges: [{ id: 'e1', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', toEnd: 'arrow', label: 'see' }],
}

test('a .canvas file round-trips through the shared maps', () => {
  const doc = new Y.Doc()
  assert.ok(applyCanvasJson(doc, JSON.stringify(file)))
  assert.deepEqual(JSON.parse(canvasToJson(doc)), file) // same order, no helper fields
  assert.equal(applyCanvasJson(doc, '{ broken'), false) // a half-written file changes nothing
  assert.equal(canvasNodes(doc).size, 3)
})

test('two people moving different cards both win', () => {
  const a = new Y.Doc()
  applyCanvasJson(a, JSON.stringify(file))
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  canvasNodes(a).set('a', { ...canvasNodes(a).get('a')!, x: 100 })
  canvasNodes(b).set('b', { ...canvasNodes(b).get('b')!, y: 500 })
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  assert.equal(canvasNodes(a).get('a')!.x, 100)
  assert.equal(canvasNodes(a).get('b')!.y, 500)
  assert.equal(canvasToJson(a), canvasToJson(b))
})

test('an external edit applies only what changed', () => {
  const doc = new Y.Doc()
  applyCanvasJson(doc, JSON.stringify(file))
  const changed = structuredClone(file)
  changed.nodes[0].text = 'Hello there'
  changed.nodes.pop()
  changed.edges = []
  let updates = 0
  doc.on('update', () => updates++)
  applyCanvasJson(doc, JSON.stringify(changed))
  assert.equal(updates, 1) // one transaction
  assert.equal(canvasNodes(doc).get('a')!.text, 'Hello there')
  assert.equal(canvasNodes(doc).has('b'), false)
})

test('canvasText: card texts, group labels and edge labels for search', () => {
  const doc = new Y.Doc()
  applyCanvasJson(doc, JSON.stringify(file))
  assert.equal(canvasText(doc), 'Hello\n\nGroup\n\nsee')
})
