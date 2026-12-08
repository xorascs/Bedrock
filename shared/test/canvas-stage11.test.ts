import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { applyCanvasJson, type CanvasEdge, type CanvasNode, canvasToJson } from '../canvas.ts'
import { edgeGeometry, edgeSlots, SLOT_STEP } from '../canvasGeometry.ts'
import { identifiers, nodeName, subgraph, toCSharpStates, toGraphJson, toMermaid } from '../canvasExport.ts'

const A = { x: 0, y: 0, width: 200, height: 100 }
const B = { x: 400, y: 0, width: 200, height: 100 }

test('aspect and style survive a JSON round-trip and stay out of the file when unset', () => {
  const json = JSON.stringify({
    nodes: [{ id: 'g', type: 'group', x: 0, y: 0, width: 960, height: 540, aspect: '16:9' }, { id: 'a', type: 'text', text: 'A', x: 10, y: 10, width: 100, height: 50 }],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'a', style: 'dashed' }, { id: 'e2', fromNode: 'a', toNode: 'g' }],
  })
  const doc = new Y.Doc()
  applyCanvasJson(doc, json)
  const back = JSON.parse(canvasToJson(doc))
  assert.equal(back.nodes.find((n: CanvasNode) => n.id === 'g').aspect, '16:9')
  assert.equal(back.edges.find((e: CanvasEdge) => e.id === 'e1').style, 'dashed')
  assert.ok(!('style' in back.edges.find((e: CanvasEdge) => e.id === 'e2')))
  assert.ok(!('aspect' in back.nodes.find((n: CanvasNode) => n.id === 'a')))
})

test('a single edge keeps the classic centred curve', () => {
  const g = edgeGeometry({ id: 'e', fromNode: 'a', toNode: 'b' }, A, B, { index: 0, count: 1 })
  assert.deepEqual([g.fs, g.ts, g.a, g.b], ['right', 'left', { x: 200, y: 50 }, { x: 400, y: 50 }])
})

test('A → B and B → A spread apart instead of overlapping; slots are deterministic', () => {
  const edges = [{ id: 'z', fromNode: 'b', toNode: 'a' }, { id: 'y', fromNode: 'a', toNode: 'b' }, { id: 'x', fromNode: 'a', toNode: 'c' }]
  const slots = edgeSlots(edges)
  assert.deepEqual(slots.get('y'), { index: 0, count: 2 })
  assert.deepEqual(slots.get('z'), { index: 1, count: 2 })
  assert.deepEqual(slots.get('x'), { index: 0, count: 1 })
  const ab = edgeGeometry(edges[1], A, B, slots.get('y'))
  const ba = edgeGeometry(edges[0], B, A, slots.get('z'))
  assert.equal(ab.a.y, 50 - SLOT_STEP / 2)
  assert.equal(ba.b.y, 50 + SLOT_STEP / 2) // the other edge lands lower on A: the two never share a point
  assert.notEqual(ab.a.y, ba.b.y)
  const many = edgeSlots(Array.from({ length: 9 }, (_, i) => ({ id: `e${i}`, fromNode: 'a', toNode: 'b' })))
  const ys = [...many.entries()].map(([id, s]) => edgeGeometry({ id, fromNode: 'a', toNode: 'b' }, A, B, s).a.y)
  assert.ok(ys.every((y) => y >= 20 && y <= 80)) // anchors stay within 20–80% of the side
})

test('self-loops leave and re-enter the same side, each further loop larger', () => {
  const slots = edgeSlots([{ id: 'l1', fromNode: 'a', toNode: 'a' }, { id: 'l2', fromNode: 'a', toNode: 'a' }])
  const l1 = edgeGeometry({ id: 'l1', fromNode: 'a', toNode: 'a', fromSide: 'top' }, A, A, slots.get('l1'))
  const l2 = edgeGeometry({ id: 'l2', fromNode: 'a', toNode: 'a', fromSide: 'top' }, A, A, slots.get('l2'))
  assert.deepEqual([l1.fs, l1.ts, l1.a.y, l1.b.y], ['top', 'top', 0, 0])
  assert.ok(l1.a.x < l1.b.x)
  assert.ok(l2.mid.y < l1.mid.y) // further out above the card
  assert.ok(Number.isFinite(l1.mid.x))
})

test('subgraph export: selection + group contents, JSON, C# enum, Mermaid', () => {
  const nodes: CanvasNode[] = [
    { id: 'g', type: 'group', label: 'Player FSM', x: 0, y: 0, width: 1000, height: 500 },
    { id: 'i', type: 'text', x: 10, y: 10, width: 100, height: 50 },
    { id: 'r', type: 'text', x: 200, y: 10, width: 100, height: 50 },
    { id: 'c', type: 'text', x: 400, y: 10, width: 100, height: 50 },
    { id: 'out', type: 'text', x: 2000, y: 10, width: 100, height: 50 },
  ]
  const texts: Record<string, string> = { i: '## Idle\n- вход', r: '**Run**', c: 'class', out: 'Outside' }
  const edges: CanvasEdge[] = [
    { id: 'e1', fromNode: 'i', toNode: 'r', label: 'input "go"' },
    { id: 'e2', fromNode: 'r', toNode: 'i', label: 'stop', style: 'dashed' },
    { id: 'e3', fromNode: 'r', toNode: 'out', label: 'away' },
    { id: 'e4', fromNode: 'c', toNode: 'c' },
  ]
  const g = subgraph(nodes, edges, new Set(['g']), (n) => texts[n.id] ?? '')
  assert.equal(g.name, 'Player FSM')
  assert.deepEqual(g.nodes.map((n) => n.name), ['Idle', 'Run', 'class'])
  assert.deepEqual(g.edges.map((e) => e.id), ['e1', 'e2', 'e4']) // the edge leaving the selection is dropped
  assert.deepEqual(JSON.parse(toGraphJson(g)).edges[1], { id: 'e2', from: 'r', to: 'i', label: 'stop', style: 'dashed' })
  const cs = toCSharpStates(g)
  assert.match(cs, /public enum PlayerFSMState\s*\{\s*Idle,\s*Run,\s*Class,\s*\}/)
  assert.match(cs, /\(PlayerFSMState\.Idle, PlayerFSMState\.Run, "input \\"go\\""\),/)
  assert.match(cs, /\(PlayerFSMState\.Class, PlayerFSMState\.Class, ""\),/)
  assert.match(cs, /public static PlayerFSMState\? Next\(/)
  const st = toMermaid(g, 'state')
  assert.match(st, /^stateDiagram-v2\n  state "Idle" as s1\n/)
  assert.match(st, /  s1 --> s2: input  go/)
  const fl = toMermaid(g, 'flow')
  assert.match(fl, /  s2 -\.->\|"stop"\| s1/)
  assert.match(fl, /  s1 -->\|"input #quot;go#quot;"\| s2/)
  assert.deepEqual(identifiers(['Idle', 'idle', '2nd state', 'class', '']), ['Idle', 'Idle_2', '_2ndState', 'Class', 'State'])
  assert.equal(nodeName({ id: 'f', type: 'file', file: 'Dir/Note.md', x: 0, y: 0, width: 1, height: 1 }), 'Note')
  assert.equal(nodeName({ id: 't', type: 'text', x: 0, y: 0, width: 1, height: 1 }, '\n# [[Boss|Босс]] **fight**'), 'Босс fight')
})
