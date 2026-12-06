// JSON Canvas 1.0 (https://jsoncanvas.org) kept as shared maps + per-card Y.Text, so concurrent edits to the same card merge cleanly.
import type * as Y from 'yjs'
import { applyTextDiff } from './diff.ts'

export type Side = 'top' | 'right' | 'bottom' | 'left'
export type CanvasNode = {
  id: string
  type: 'text' | 'file' | 'link' | 'group'
  x: number
  y: number
  width: number
  height: number
  color?: string
  /** Legacy inline text (pre-per-card Y.Text docs) and JSON Canvas serialization field; live text lives in `cardText(doc, id)`. */
  text?: string
  file?: string
  subpath?: string
  url?: string
  label?: string
  background?: string
  backgroundStyle?: 'cover' | 'ratio' | 'repeat'
  /** Stacking order (the position in the JSON file); not written to the file itself. */
  z?: number
}
export type CanvasEdge = {
  id: string
  fromNode: string
  fromSide?: Side
  fromEnd?: 'none' | 'arrow'
  toNode: string
  toSide?: Side
  toEnd?: 'none' | 'arrow'
  color?: string
  label?: string
}

export const canvasNodes = (doc: Y.Doc) => doc.getMap<CanvasNode>('nodes')
export const canvasEdges = (doc: Y.Doc) => doc.getMap<CanvasEdge>('edges')
/** Shared text of one text card (deterministic top-level Y.Text so concurrent edits on the same card merge cleanly). */
export const cardText = (doc: Y.Doc, id: string) => doc.getText(`card:${id}`)

/** Current text of a text card, falling back to legacy inline `node.text` on older Yjs docs. */
export function nodeText(doc: Y.Doc, node: CanvasNode): string {
  if (node.type !== 'text') return ''
  const y = cardText(doc, node.id)
  return y.length || node.text === undefined ? y.toString() : node.text
}

/** Upgrades a legacy inline-text card into its per-card Y.Text once before editing, and returns that Y.Text. */
export function ensureCardText(doc: Y.Doc, id: string): Y.Text {
  const y = cardText(doc, id)
  const n = canvasNodes(doc).get(id)
  if (n?.type === 'text' && n.text !== undefined) {
    doc.transact(() => {
      if (y.length === 0 && n.text) y.insert(0, n.text)
      const { text: _t, ...rest } = n
      canvasNodes(doc).set(id, rest)
    })
  }
  return y
}

/** Sets a text card's content via minimal diff in its per-card Y.Text. */
export function setCardText(doc: Y.Doc, id: string, text: string) {
  applyTextDiff(cardText(doc, id), text)
}

/** Nodes in stacking order (groups first, as Obsidian draws them). */
export function sortedNodes(doc: Y.Doc): CanvasNode[] {
  return [...canvasNodes(doc).values()].sort((a, b) => (a.type === 'group' ? 0 : 1) - (b.type === 'group' ? 0 : 1) || (a.z ?? 0) - (b.z ?? 0) || a.id.localeCompare(b.id))
}

/** The file as Obsidian writes it (tab-indented JSON). */
export function canvasToJson(doc: Y.Doc): string {
  const nodes = [...canvasNodes(doc).values()]
    .sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || a.id.localeCompare(b.id))
    .map((node) => {
      const { z: _z, text: _t, ...rest } = node
      return node.type === 'text' ? { ...rest, text: nodeText(doc, node) } : rest
    })
  const edges = [...canvasEdges(doc).values()].sort((a, b) => a.id.localeCompare(b.id))
  return JSON.stringify({ nodes, edges }, null, '\t')
}

/** Applies a .canvas file's content (from disk or a template) with the smallest set of changes. Invalid JSON is ignored. */
export function applyCanvasJson(doc: Y.Doc, json: string): boolean {
  let data: { nodes?: unknown; edges?: unknown }
  try {
    data = json.trim() ? JSON.parse(json) : {}
  } catch {
    return false
  }
  const nodes = Array.isArray(data.nodes) ? (data.nodes as CanvasNode[]).filter(validNode) : []
  const edges = Array.isArray(data.edges) ? (data.edges as CanvasEdge[]).filter(validEdge) : []
  doc.transact(() => {
    const map = canvasNodes(doc)
    const keep = new Set(nodes.map((n) => n.id))
    for (const id of [...map.keys()]) {
      if (keep.has(id)) continue
      const old = map.get(id)
      map.delete(id)
      if (old?.type === 'text') {
        const y = cardText(doc, id)
        if (y.length) y.delete(0, y.length)
      }
    }
    const stripped = nodes.map((n, i) => {
      if (n.type !== 'text') return { ...n, z: i }
      const { text, ...rest } = n
      applyTextDiff(cardText(doc, n.id), typeof text === 'string' ? text : '')
      return { ...rest, z: i }
    })
    syncMap(map, stripped)
    syncMap(canvasEdges(doc), edges)
  })
  return true
}

function syncMap<T extends { id: string }>(map: Y.Map<T>, items: T[]) {
  const keep = new Set(items.map((i) => i.id))
  for (const id of [...map.keys()]) if (!keep.has(id)) map.delete(id)
  for (const item of items) if (JSON.stringify(map.get(item.id)) !== JSON.stringify(item)) map.set(item.id, item)
}

const validNode = (n: CanvasNode) =>
  !!n && typeof n.id === 'string' && ['text', 'file', 'link', 'group'].includes(n.type) && [n.x, n.y, n.width, n.height].every(Number.isFinite)
const validEdge = (e: CanvasEdge) => !!e && typeof e.id === 'string' && typeof e.fromNode === 'string' && typeof e.toNode === 'string'

/** Everything a person can read on the canvas (card texts, group labels, web addresses, edge labels), for vault search. */
export function canvasText(doc: Y.Doc): string {
  const nodes = [...canvasNodes(doc).values()].sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || a.id.localeCompare(b.id))
  const parts = nodes.map((n) => (n.type === 'text' ? nodeText(doc, n) : (n.label ?? n.url ?? '')))
  for (const e of canvasEdges(doc).values()) parts.push(e.label ?? '')
  return parts.filter(Boolean).join('\n\n')
}

/** Obsidian's preset colours "1"–"6"; anything else is a hex colour. */
export const CANVAS_COLORS: Record<string, string> = { '1': '#e93147', '2': '#ec7500', '3': '#e0ac00', '4': '#08b94e', '5': '#00bfbc', '6': '#7852ee' }
export const colorOf = (c?: string) => (c ? (CANVAS_COLORS[c] ?? c) : undefined)

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16)
