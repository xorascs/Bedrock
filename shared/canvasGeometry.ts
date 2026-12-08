// Edge geometry for JSON Canvas, shared by the app (and its PNG export, which captures the same SVG) and the public site,
// so an edge looks the same everywhere: Bézier curves between card sides, parallel / opposite edges between the same
// two cards spread apart, and loops for an edge from a card to itself (a state machine's self-transition).

export type Side = 'top' | 'right' | 'bottom' | 'left'
export type Point = { x: number; y: number }
export type Box = { x: number; y: number; width: number; height: number }
export type EdgeLike = { id: string; fromNode: string; toNode: string; fromSide?: Side; toSide?: Side }
export type EdgeGeometry = { d: string; a: Point; b: Point; fs: Side; ts: Side; mid: Point }
export type Slot = { index: number; count: number }

export const DIR: Record<Side, Point> = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } }
/** Spread between parallel edges, px. */
export const SLOT_STEP = 28

export const centreOf = (n: Box): Point => ({ x: n.x + n.width / 2, y: n.y + n.height / 2 })

/** A point on a side, `t` of the way along it (0.5: the middle). */
export function anchor(n: Box, side: Side, t = 0.5): Point {
  if (side === 'top' || side === 'bottom') return { x: n.x + n.width * t, y: side === 'top' ? n.y : n.y + n.height }
  return { x: side === 'left' ? n.x : n.x + n.width, y: n.y + n.height * t }
}

/** The side of `n` facing point `p`. */
export function nearestSide(n: Box, p: Point): Side {
  const c = centreOf(n)
  const dx = (p.x - c.x) / n.width, dy = (p.y - c.y) / n.height
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top'
}

export function controls(a: Point, as: Side, b: Point, bs: Side): [Point, Point] {
  const k = Math.max(40, Math.hypot(b.x - a.x, b.y - a.y) / 2.5)
  return [
    { x: a.x + DIR[as].x * k, y: a.y + DIR[as].y * k },
    { x: b.x + DIR[bs].x * k, y: b.y + DIR[bs].y * k },
  ]
}

const r = (v: number) => Math.round(v * 10) / 10
const bezierMid = (a: Point, c1: Point, c2: Point, b: Point): Point => ({ x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 })

export function curve(a: Point, as: Side, b: Point, bs: Side): string {
  const [c1, c2] = controls(a, as, b, bs)
  return `M${r(a.x)} ${r(a.y)}C${r(c1.x)} ${r(c1.y)} ${r(c2.x)} ${r(c2.y)} ${r(b.x)} ${r(b.y)}`
}

/** Arrowhead with its tip on the card's edge, pointing into the card. */
export function arrow(tip: Point, side: Side): string {
  const d = DIR[side], len = 12, half = 6
  const bx = tip.x + d.x * len, by = tip.y + d.y * len
  return `M${r(tip.x)} ${r(tip.y)}L${r(bx - d.y * half)} ${r(by + d.x * half)}L${r(bx + d.y * half)} ${r(by - d.x * half)}Z`
}

/**
 * Each edge's place among the edges joining the same two cards (either direction): index / count, ordered by id so every
 * client agrees. Self-loops are counted per card.
 */
export function edgeSlots(edges: EdgeLike[]): Map<string, Slot> {
  const groups = new Map<string, string[]>()
  for (const e of edges) {
    const key = e.fromNode === e.toNode ? `${e.fromNode}\u0000loop` : [e.fromNode, e.toNode].sort().join('\u0000')
    const list = groups.get(key)
    if (list) list.push(e.id)
    else groups.set(key, [e.id])
  }
  const out = new Map<string, Slot>()
  for (const ids of groups.values()) ids.sort().forEach((id, index) => out.set(id, { index, count: ids.length }))
  return out
}

/** Where along a side an edge in `slot` attaches: spread by SLOT_STEP around the middle, kept within 20–80% of the side. */
function along(n: Box, side: Side, slot: Slot): number {
  if (slot.count < 2) return 0.5
  const len = side === 'top' || side === 'bottom' ? n.width : n.height
  const offset = (slot.index - (slot.count - 1) / 2) * SLOT_STEP
  return Math.min(0.8, Math.max(0.2, 0.5 + offset / len))
}

/** The path, end points, sides and label position of an edge (`slot` from edgeSlots). */
export function edgeGeometry(e: EdgeLike, from: Box, to: Box, slot: Slot = { index: 0, count: 1 }): EdgeGeometry {
  if (e.fromNode === e.toNode) return loopGeometry(from, e.fromSide ?? e.toSide ?? 'right', slot)
  const fs = e.fromSide ?? nearestSide(from, centreOf(to))
  const ts = e.toSide ?? nearestSide(to, centreOf(from))
  // Both ends move the same world direction (down / right), so A→B and B→A stay side by side instead of crossing.
  const a = anchor(from, fs, along(from, fs, slot)), b = anchor(to, ts, along(to, ts, slot))
  const [c1, c2] = controls(a, fs, b, ts)
  return { d: curve(a, fs, b, ts), a, b, fs, ts, mid: bezierMid(a, c1, c2, b) }
}

/** An edge from a card to itself: out of one side and back into it, each further loop a bit larger. */
function loopGeometry(n: Box, side: Side, slot: Slot): EdgeGeometry {
  const a = anchor(n, side, 0.3), b = anchor(n, side, 0.7)
  const k = 60 + slot.index * 24
  const c1 = { x: a.x + DIR[side].x * k, y: a.y + DIR[side].y * k }
  const c2 = { x: b.x + DIR[side].x * k, y: b.y + DIR[side].y * k }
  return { d: `M${r(a.x)} ${r(a.y)}C${r(c1.x)} ${r(c1.y)} ${r(c2.x)} ${r(c2.y)} ${r(b.x)} ${r(b.y)}`, a, b, fs: side, ts: side, mid: bezierMid(a, c1, c2, b) }
}

/** stroke-dasharray of an edge style (solid: none). */
export const dashOf = (style?: string) => (style === 'dashed' ? '8 6' : style === 'dotted' ? '2 6' : undefined)
