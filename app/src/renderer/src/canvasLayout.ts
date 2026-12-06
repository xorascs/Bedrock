// Canvas geometry without the DOM: align / distribute / arrange selected cards and snap a dragged box.
export type Box = { id: string; x: number; y: number; width: number; height: number }
export type Positions = Map<string, { x: number; y: number }>
export type Align = 'left' | 'right' | 'top' | 'bottom' | 'hcenter' | 'vcenter'

export function bounds(boxes: Box[]) {
  const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y))
  const x1 = Math.max(...boxes.map((b) => b.x + b.width)), y1 = Math.max(...boxes.map((b) => b.y + b.height))
  return { x0, y0, x1, y1 }
}

/** `hcenter`: one vertical axis through all centres; `vcenter`: one horizontal axis. */
export function align(boxes: Box[], how: Align): Positions {
  const { x0, y0, x1, y1 } = bounds(boxes)
  return new Map(
    boxes.map((b) => {
      let { x, y } = b
      if (how === 'left') x = x0
      else if (how === 'right') x = x1 - b.width
      else if (how === 'hcenter') x = Math.round((x0 + x1) / 2 - b.width / 2)
      else if (how === 'top') y = y0
      else if (how === 'bottom') y = y1 - b.height
      else y = Math.round((y0 + y1) / 2 - b.height / 2)
      return [b.id, { x, y }]
    }),
  )
}

/** Equal gaps between neighbours along an axis; the outermost cards stay put. */
export function distribute(boxes: Box[], axis: 'x' | 'y'): Positions {
  const size = axis === 'x' ? 'width' : 'height'
  const sorted = [...boxes].sort((a, b) => a[axis] - b[axis])
  const out: Positions = new Map(boxes.map((b) => [b.id, { x: b.x, y: b.y }]))
  if (sorted.length < 3) return out
  const first = sorted[0], last = sorted[sorted.length - 1]
  const span = last[axis] + last[size] - first[axis]
  const gap = (span - sorted.reduce((s, b) => s + b[size], 0)) / (sorted.length - 1)
  let at = first[axis]
  for (const b of sorted) {
    out.get(b.id)![axis] = Math.round(at)
    at += b[size] + gap
  }
  return out
}

/** Row (left to right), column (top to bottom) or a square-ish grid in reading order, starting at the top-left card. */
export function arrange(boxes: Box[], how: 'row' | 'column' | 'grid', gap = 40): Positions {
  if (!boxes.length) return new Map()
  const { x0, y0 } = bounds(boxes)
  const order = [...boxes].sort(how === 'row' ? (a, b) => a.x - b.x : how === 'column' ? (a, b) => a.y - b.y : (a, b) => a.y - b.y || a.x - b.x)
  const out: Positions = new Map()
  if (how !== 'grid') {
    let at = how === 'row' ? x0 : y0
    for (const b of order) {
      out.set(b.id, how === 'row' ? { x: at, y: y0 } : { x: x0, y: at })
      at += (how === 'row' ? b.width : b.height) + gap
    }
    return out
  }
  const cols = Math.ceil(Math.sqrt(order.length))
  const cw = Math.max(...order.map((b) => b.width)) + gap, ch = Math.max(...order.map((b) => b.height)) + gap
  order.forEach((b, i) => out.set(b.id, { x: x0 + (i % cols) * cw, y: y0 + Math.floor(i / cols) * ch }))
  return out
}

export type SnapOptions = { grid?: number; objects?: boolean; threshold: number }

/**
 * Where a dragged box (its new top-left) should land: lined up with another card's edge or centre when one is
 * within `threshold`, otherwise on the grid. Each axis snaps on its own.
 */
export function snap(box: Omit<Box, 'id'>, others: Box[], opt: SnapOptions): { x: number; y: number } {
  const axis = (pos: number, size: number, key: 'x' | 'y', len: 'width' | 'height') => {
    let best: { d: number; to: number } | null = null
    if (opt.objects) {
      const mine = [0, size / 2, size]
      for (const o of others) {
        for (const t of [o[key], o[key] + o[len] / 2, o[key] + o[len]]) {
          for (const m of mine) {
            const d = Math.abs(pos + m - t)
            if (d <= opt.threshold && (!best || d < best.d)) best = { d, to: t - m }
          }
        }
      }
    }
    if (best) return Math.round(best.to)
    return opt.grid ? Math.round(pos / opt.grid) * opt.grid : Math.round(pos)
  }
  return { x: axis(box.x, box.width, 'x', 'width'), y: axis(box.y, box.height, 'y', 'height') }
}

export type CanvasViewport = { x: number; y: number; zoom: number }
export type CanvasPoint = { x: number; y: number }

/** Computes the new canvas viewport for a two-finger pinch + pan gesture (coordinates relative to the canvas box). */
export function pinchViewport(
  from: CanvasViewport,
  a0: CanvasPoint,
  b0: CanvasPoint,
  a1: CanvasPoint,
  b1: CanvasPoint,
  minZoom = 0.1,
  maxZoom = 2,
): CanvasViewport {
  const m0x = (a0.x + b0.x) / 2, m0y = (a0.y + b0.y) / 2
  const m1x = (a1.x + b1.x) / 2, m1y = (a1.y + b1.y) / 2
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y)
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y)
  if (d0 < 1) return { zoom: from.zoom, x: from.x + (m1x - m0x), y: from.y + (m1y - m0y) }
  const zoom = Math.min(maxZoom, Math.max(minZoom, from.zoom * (d1 / d0)))
  return {
    zoom,
    x: m1x - ((m0x - from.x) * zoom) / from.zoom,
    y: m1y - ((m0y - from.y) * zoom) / from.zoom,
  }
}
