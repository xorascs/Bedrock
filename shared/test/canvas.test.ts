import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { applyCanvasJson, canvasNodes, canvasProperties, canvasText, canvasToJson, cardText, ensureCardText, nodeText, setCanvasProperties } from '../canvas.ts'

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
  assert.equal(cardText(doc, 'a').toString(), 'Hello there')
  assert.equal(nodeText(doc, canvasNodes(doc).get('a')!), 'Hello there')
  assert.equal(canvasNodes(doc).has('b'), false)
})

test('two people editing the same text card concurrently merge cleanly via per-card Y.Text', () => {
  const a = new Y.Doc()
  applyCanvasJson(a, JSON.stringify(file))
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))

  // Alice edits the start of card 'a' while Bob edits the end AND moves the card.
  cardText(a, 'a').insert(0, 'Say: ')
  cardText(b, 'a').insert(5, ' world')
  canvasNodes(b).set('a', { ...canvasNodes(b).get('a')!, x: 42 })

  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))

  assert.equal(cardText(a, 'a').toString(), 'Say: Hello world')
  assert.equal(cardText(b, 'a').toString(), 'Say: Hello world')
  assert.equal(canvasNodes(a).get('a')!.x, 42)
  assert.equal(canvasToJson(a), canvasToJson(b))
  assert.equal(JSON.parse(canvasToJson(a)).nodes[0].text, 'Say: Hello world')
})

test('legacy canvas docs with inline node.text still read and upgrade cleanly to Y.Text', () => {
  const doc = new Y.Doc()
  canvasNodes(doc).set('old', { id: 'old', type: 'text', text: 'Legacy text', x: 0, y: 0, width: 200, height: 80, z: 0 })
  assert.equal(nodeText(doc, canvasNodes(doc).get('old')!), 'Legacy text')
  assert.equal(canvasText(doc), 'Legacy text')
  assert.equal(JSON.parse(canvasToJson(doc)).nodes[0].text, 'Legacy text')

  // Upgrading moves inline text into card:old and clears the legacy property so deleting all text stays empty.
  const y = ensureCardText(doc, 'old')
  assert.equal(y.toString(), 'Legacy text')
  assert.equal(canvasNodes(doc).get('old')!.text, undefined)
  y.delete(0, y.length)
  assert.equal(nodeText(doc, canvasNodes(doc).get('old')!), '')
  assert.equal(JSON.parse(canvasToJson(doc)).nodes[0].text, '')
})

test('canvasText: card texts, group labels and edge labels for search', () => {
  const doc = new Y.Doc()
  applyCanvasJson(doc, JSON.stringify(file))
  assert.equal(canvasText(doc), 'Hello\n\nGroup\n\nsee')
})

test('canvas properties sync across peers and round-trip through .canvas JSON', () => {
  const a = new Y.Doc()
  const b = new Y.Doc()
  applyCanvasJson(a, JSON.stringify(file))
  assert.equal('properties' in JSON.parse(canvasToJson(a)), false) // empty properties omitted

  setCanvasProperties(a, { tags: ['board', 'design'], status: 'active' })
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  assert.deepEqual(canvasProperties(b), { tags: ['board', 'design'], status: 'active' })
  const json = canvasToJson(b)
  assert.deepEqual(JSON.parse(json).properties, { tags: ['board', 'design'], status: 'active' })

  const c = new Y.Doc()
  assert.ok(applyCanvasJson(c, json))
  assert.deepEqual(canvasProperties(c), { tags: ['board', 'design'], status: 'active' })

  setCanvasProperties(c, { status: 'done' })
  assert.deepEqual(canvasProperties(c), { status: 'done' })
  assert.ok(applyCanvasJson(c, JSON.stringify(file)))
  assert.deepEqual(canvasProperties(c), {})
})
